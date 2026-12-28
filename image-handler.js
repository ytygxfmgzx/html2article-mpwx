const MAX_WECHAT_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_WECHAT_IMAGE_SIDE = 2560;
const CONVERT_REQUIRED_MIMES = new Set([
    'image/webp',
    'image/avif',
    'image/bmp',
    'image/x-ms-bmp',
    'image/svg+xml'
]);

function isValidHttpUrl(url) {
    return typeof url === 'string' && /^https?:\/\/.+/i.test(url.trim());
}

function isWeChatCdnUrl(url) {
    if (!isValidHttpUrl(url)) return false;
    try {
        const host = new URL(url).hostname.toLowerCase();
        return host.endsWith('mmbiz.qpic.cn') || host.endsWith('mmbiz.qlogo.cn');
    } catch {
        return url.includes('mmbiz.qpic.cn') || url.includes('mmbiz.qlogo.cn');
    }
}

// 剥离查询参数与锚点，统一路径分隔符并解码中文或空格文件名
function extractFilename(src) {
    if (typeof src !== 'string') return '';
    const withoutHash = src.split('#')[0];
    const withoutQuery = withoutHash.split('?')[0];
    const normalized = withoutQuery.replace(/\\/g, '/');
    const parts = normalized.split('/');
    const rawName = parts[parts.length - 1] || '';
    try {
        return decodeURIComponent(rawName);
    } catch {
        return rawName;
    }
}

// 解析 data URL 的 MIME 与编码类型
function parseDataUrlMeta(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
        return { mimeType: 'image/png', isBase64: false, payload: '' };
    }
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) {
        return { mimeType: 'image/png', isBase64: false, payload: '' };
    }
    const header = dataUrl.slice(5, commaIdx);
    const payload = dataUrl.slice(commaIdx + 1);
    const isBase64 = /;base64/i.test(header);
    const mimeMatch = header.match(/^([^;,]+)/);
    let mimeType = mimeMatch ? mimeMatch[1].trim().toLowerCase() : 'image/png';
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
    if (!mimeType.startsWith('image/')) mimeType = 'image/png';
    return { mimeType, isBase64, payload };
}

// 估算 data URL 解码后的字节大小
function estimateDataUrlBytes(dataUrl) {
    const { isBase64, payload } = parseDataUrlMeta(dataUrl);
    if (!payload) return 0;
    if (!isBase64) {
        try {
            return decodeURIComponent(payload).length;
        } catch {
            return payload.length;
        }
    }
    const cleaned = payload.replace(/\s+/g, '');
    const padding = cleaned.endsWith('==') ? 2 : (cleaned.endsWith('=') ? 1 : 0);
    return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}

// 仅扫描 <img> 标签并按原始 src 去重，绝不触碰代码手写的内联 <svg> 及其 SMIL 动画
function classifyImages(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const images = Array.from(doc.querySelectorAll('img'));
    const result = { skip: [], remote: [], local: [], dataUrl: [], orderedUploadItems: [] };
    const seen = new Map();
    let dataIdx = 0;
    let skipIdx = 0;
    let orderIndex = 0;

    for (const img of images) {
        const rawSrc = img.getAttribute('src');
        if (!rawSrc) continue;
        const src = rawSrc.trim();
        if (!src) continue;

        if (seen.has(src)) {
            seen.get(src).count++;
            continue;
        }

        if (src.startsWith('data:')) {
            dataIdx++;
            const { mimeType } = parseDataUrlMeta(src);
            const item = {
                originalSrc: rawSrc,
                key: src,
                mimeType,
                filename: `内嵌图片-${dataIdx}`,
                label: `内嵌图片-${dataIdx}`,
                type: 'dataUrl',
                count: 1,
                orderIndex: orderIndex++
            };
            seen.set(src, item);
            result.dataUrl.push(item);
            result.orderedUploadItems.push(item);
        } else if (/^https?:\/\//i.test(src)) {
            if (isWeChatCdnUrl(src)) {
                skipIdx++;
                const rawFname = extractFilename(src);
                const skipLabel = (rawFname && !/^\d+$/.test(rawFname)) ? rawFname : `微信图片-${skipIdx}`;
                const item = {
                    originalSrc: rawSrc,
                    key: src,
                    filename: skipLabel,
                    label: skipLabel,
                    type: 'skip',
                    count: 1,
                    orderIndex: orderIndex++
                };
                seen.set(src, item);
                result.skip.push(item);
            } else {
                const fname = extractFilename(src) || '远程图片';
                const item = {
                    originalSrc: rawSrc,
                    key: src,
                    filename: fname,
                    label: fname,
                    type: 'remote',
                    count: 1,
                    orderIndex: orderIndex++
                };
                seen.set(src, item);
                result.remote.push(item);
                result.orderedUploadItems.push(item);
            }
        } else {
            const fname = extractFilename(src) || src;
            const item = {
                originalSrc: rawSrc,
                key: src,
                filename: fname,
                label: fname,
                type: 'local',
                count: 1,
                orderIndex: orderIndex++
            };
            seen.set(src, item);
            result.local.push(item);
            result.orderedUploadItems.push(item);
        }
    }

    return result;
}

// 查找 urlMap 中对应的微信链接，兼容原始键与去空白键
function lookupMappedUrl(urlMap, rawSrc) {
    if (!urlMap || !rawSrc) return null;
    const hit = urlMap.get(rawSrc) || urlMap.get(rawSrc.trim());
    return isValidHttpUrl(hit) ? hit.trim() : null;
}

// 判断 failedSrcs 是否包含给定 src
function isFailedSrc(failedSrcs, rawSrc) {
    if (!failedSrcs || !rawSrc) return false;
    if (failedSrcs instanceof Set) {
        return failedSrcs.has(rawSrc) || failedSrcs.has(rawSrc.trim());
    }
    if (Array.isArray(failedSrcs)) {
        return failedSrcs.includes(rawSrc) || failedSrcs.includes(rawSrc.trim());
    }
    return false;
}

// 使用 DOMParser 进行属性级精准替换，彻底避免超长 base64 正则失效与转义错位
function replaceImageUrlsWithStats(html, urlMap, failedSrcs, options = {}) {
    const {
        removeFailed = false,
        setDataSrc = true,
        preserveDocument = false
    } = options;

    if (typeof html !== 'string' || !html) {
        return { html: '', replacedCount: 0, removedCount: 0 };
    }

    const hasUrlMap = Boolean(urlMap && urlMap.size > 0);
    const hasFailedToRemove = Boolean(
        removeFailed && failedSrcs && (failedSrcs instanceof Set ? failedSrcs.size > 0 : failedSrcs.length > 0)
    );
    // 无待替换或待移除图片时原样返回，避免无谓的 DOM 重序列化
    if (!hasUrlMap && !hasFailedToRemove) {
        return { html, replacedCount: 0, removedCount: 0 };
    }

    const hasDoctype = /^\s*<!doctype\b/i.test(html);
    const isFullDoc = /^\s*(<!doctype|<html\b)/i.test(html);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const images = Array.from(doc.querySelectorAll('img'));

    let replacedCount = 0;
    let removedCount = 0;

    for (const img of images) {
        const rawSrc = img.getAttribute('src');
        if (!rawSrc) continue;

        const cdnUrl = lookupMappedUrl(urlMap, rawSrc);
        if (cdnUrl) {
            img.setAttribute('src', cdnUrl);
            if (setDataSrc) {
                img.setAttribute('data-src', cdnUrl);
            }
            replacedCount++;
            continue;
        }

        if (removeFailed && isFailedSrc(failedSrcs, rawSrc)) {
            img.remove();
            removedCount++;
        }
    }

    const outputHtml = (preserveDocument && isFullDoc)
        ? `${hasDoctype ? '<!DOCTYPE html>\n' : ''}${doc.documentElement.outerHTML}`
        : doc.body.innerHTML;

    return { html: outputHtml, replacedCount, removedCount };
}

function replaceImageUrls(html, urlMap, failedSrcs, options = {}) {
    return replaceImageUrlsWithStats(html, urlMap, failedSrcs, options).html;
}

// 按指定格式导出全部已上传图片链接，便于批量粘贴或外部替换
function formatBatchLinks(items, format = 'urls') {
    if (!Array.isArray(items) || items.length === 0) return '';
    const valid = items.filter(item => item && isValidHttpUrl(item.cdnUrl));
    if (valid.length === 0) return '';

    switch (format) {
        case 'mapping':
            return valid.map(item => {
                const name = item.type === 'dataUrl'
                    ? (item.label || item.filename || '内嵌图片')
                    : (item.originalSrc || item.label || item.filename || '图片');
                return `${name} -> ${item.cdnUrl}`;
            }).join('\n');

        case 'markdown':
            return valid.map(item => {
                const alt = item.label || item.filename || '图片';
                return `![${alt}](${item.cdnUrl})`;
            }).join('\n');

        case 'json':
            return JSON.stringify(
                valid.map(item => ({
                    label: item.label || item.filename || '图片',
                    source: item.type === 'dataUrl' ? (item.label || 'data-url') : (item.originalSrc || ''),
                    type: item.type || 'unknown',
                    url: item.cdnUrl
                })),
                null,
                2
            );

        case 'urls':
        default:
            return valid.map(item => item.cdnUrl).join('\n');
    }
}

function fetchImageViaBackground(url) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'fetchImage', url }, (resp) => {
            if (chrome.runtime.lastError || !resp) {
                resolve({ success: false, error: chrome.runtime.lastError?.message || '后台无响应' });
            } else {
                resolve(resp);
            }
        });
    });
}

function readFileAsDataUrl(file) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => {
            const dataUrl = typeof reader.result === 'string' ? reader.result : '';
            const { mimeType } = parseDataUrlMeta(dataUrl);
            resolve({
                dataUrl,
                mimeType: mimeType || file.type || 'image/png',
                name: file.name
            });
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
    });
}

// 规范化 data URL 并构造可加载的 Blob（兼容非 base64 编码的 SVG data URL）
function dataUrlToBlob(dataUrl, fallbackMime) {
    const { mimeType, isBase64, payload } = parseDataUrlMeta(dataUrl);
    const finalMime = mimeType || fallbackMime || 'image/png';

    if (isBase64) {
        const cleanBase64 = payload.replace(/\s+/g, '');
        const binary = atob(cleanBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return new Blob([bytes], { type: finalMime });
    }

    let decoded = payload;
    try {
        decoded = decodeURIComponent(payload);
    } catch {
        // 保持原始内容
    }
    return new Blob([decoded], { type: finalMime });
}

function canvasToDataUrl(canvas, mimeType, quality) {
    if (typeof quality === 'number') {
        return canvas.toDataURL(mimeType, quality);
    }
    return canvas.toDataURL(mimeType);
}

// 通过离屏 Image 解码为 Canvas 可绘制对象，兼容 SVG data URL 矢量光栅化
function loadImageElement(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('图片解码失败'));
        img.src = src;
    });
}

// 判断图片像素是否包含透明通道，避免透明图被转成黑底 JPEG
function canvasHasTransparency(ctx, width, height) {
    const sampleW = Math.min(width, 64);
    const sampleH = Math.min(height, 64);
    const stepX = Math.max(1, Math.floor(width / sampleW));
    const stepY = Math.max(1, Math.floor(height / sampleH));
    try {
        const data = ctx.getImageData(0, 0, width, height).data;
        for (let y = 0; y < height; y += stepY) {
            for (let x = 0; x < width; x += stepX) {
                if (data[(y * width + x) * 4 + 3] < 250) return true;
            }
        }
    } catch {
        return true;
    }
    return false;
}

// 上传前对 <img> 源图做微信兼容性预检与转码压缩，不触碰任何代码内联 <svg> 且完整保留 GIF 动图
async function normalizeImageForWeChat(dataUrl, mimeType, maxBytes = MAX_WECHAT_IMAGE_BYTES) {
    const meta = parseDataUrlMeta(dataUrl);
    let normalizedMime = (mimeType || meta.mimeType || 'image/png').split(';')[0].trim().toLowerCase();
    if (normalizedMime === 'image/jpg') normalizedMime = 'image/jpeg';

    // 清理 base64 内换行空格
    let cleanDataUrl = dataUrl;
    if (meta.isBase64) {
        cleanDataUrl = `data:${normalizedMime};base64,${meta.payload.replace(/\s+/g, '')}`;
    }

    // GIF 动画原样透传，防止 Canvas 抽成静态单帧
    if (normalizedMime === 'image/gif') {
        return { dataUrl: cleanDataUrl, mimeType: 'image/gif', converted: false };
    }

    const estimatedBytes = estimateDataUrlBytes(cleanDataUrl);
    const needsFormatConvert = CONVERT_REQUIRED_MIMES.has(normalizedMime) || !meta.isBase64;
    const needsCompress = estimatedBytes > maxBytes;

    if (!needsFormatConvert && !needsCompress) {
        return { dataUrl: cleanDataUrl, mimeType: normalizedMime, converted: false };
    }

    // 在浏览器环境执行离屏 Canvas 转码与按比例压缩
    if (typeof document === 'undefined') {
        return { dataUrl: cleanDataUrl, mimeType: normalizedMime, converted: false };
    }

    let blobUrl = null;
    try {
        const blob = dataUrlToBlob(cleanDataUrl, normalizedMime);
        blobUrl = URL.createObjectURL(blob);
        const img = await loadImageElement(blobUrl);

        let targetW = img.naturalWidth || img.width || 1200;
        let targetH = img.naturalHeight || img.height || 800;

        // 限制最大边长，避免超大尺寸图片触发微信接口拒收或浏览器内存峰值
        const maxDim = Math.max(targetW, targetH);
        if (maxDim > MAX_WECHAT_IMAGE_SIDE) {
            const scale = MAX_WECHAT_IMAGE_SIDE / maxDim;
            targetW = Math.max(1, Math.round(targetW * scale));
            targetH = Math.max(1, Math.round(targetH * scale));
        }

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const keepAlpha = normalizedMime === 'image/svg+xml'
            || normalizedMime === 'image/png'
            || normalizedMime === 'image/webp'
            || normalizedMime === 'image/avif'
            ? canvasHasTransparency(ctx, targetW, targetH)
            : false;

        if (keepAlpha) {
            let pngUrl = canvasToDataUrl(canvas, 'image/png');
            if (estimateDataUrlBytes(pngUrl) <= maxBytes) {
                return { dataUrl: pngUrl, mimeType: 'image/png', converted: true };
            }
            // 超大透明 PNG 逐级缩小边长直至体积合规
            let curW = targetW;
            let curH = targetH;
            for (let step = 0; step < 3; step++) {
                curW = Math.max(1, Math.round(curW * 0.78));
                curH = Math.max(1, Math.round(curH * 0.78));
                canvas.width = curW;
                canvas.height = curH;
                ctx.clearRect(0, 0, curW, curH);
                ctx.drawImage(img, 0, 0, curW, curH);
                pngUrl = canvasToDataUrl(canvas, 'image/png');
                if (estimateDataUrlBytes(pngUrl) <= maxBytes) {
                    return { dataUrl: pngUrl, mimeType: 'image/png', converted: true };
                }
            }
            return { dataUrl: pngUrl, mimeType: 'image/png', converted: true };
        }

        // 不透明图片转为 JPEG，白底填充防止透明边变黑，逐档压缩质量
        const jpgCanvas = document.createElement('canvas');
        jpgCanvas.width = targetW;
        jpgCanvas.height = targetH;
        const jpgCtx = jpgCanvas.getContext('2d');
        jpgCtx.fillStyle = '#ffffff';
        jpgCtx.fillRect(0, 0, targetW, targetH);
        jpgCtx.drawImage(img, 0, 0, targetW, targetH);

        for (const q of [0.9, 0.8, 0.7]) {
            const jpgUrl = canvasToDataUrl(jpgCanvas, 'image/jpeg', q);
            if (estimateDataUrlBytes(jpgUrl) <= maxBytes) {
                return { dataUrl: jpgUrl, mimeType: 'image/jpeg', converted: true };
            }
        }
        return {
            dataUrl: canvasToDataUrl(jpgCanvas, 'image/jpeg', 0.65),
            mimeType: 'image/jpeg',
            converted: true
        };
    } catch (err) {
        console.warn('[html2article] normalizeImageForWeChat failed, fallback raw:', err?.message || err);
        return { dataUrl: cleanDataUrl, mimeType: normalizedMime, converted: false };
    } finally {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
}

// 调用注入到微信页面主上下文的上传函数，返回统一结果对象与明确错误原因
function uploadImageToWeChatCDN(tabId, dataUrl, mimeType) {
    return new Promise((resolve) => {
        if (!tabId) {
            resolve({ ok: false, error: '未检测到微信公众号标签页' });
            return;
        }
        chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN',
            func: uploadImageInPageContext,
            args: [dataUrl, mimeType]
        }, (results) => {
            if (chrome.runtime.lastError) {
                resolve({ ok: false, error: chrome.runtime.lastError.message || '脚本执行失败' });
                return;
            }
            const res = results && results[0] && results[0].result;
            if (!res || typeof res !== 'object') {
                resolve({ ok: false, error: '上传脚本未返回结果' });
                return;
            }
            if (res.ok && isValidHttpUrl(res.cdnUrl)) {
                resolve({ ok: true, cdnUrl: res.cdnUrl.trim() });
                return;
            }
            resolve({ ok: false, error: res.error || '未返回有效图片链接' });
        });
    });
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        isValidHttpUrl,
        isWeChatCdnUrl,
        extractFilename,
        parseDataUrlMeta,
        estimateDataUrlBytes,
        classifyImages,
        replaceImageUrls,
        replaceImageUrlsWithStats,
        formatBatchLinks,
        normalizeImageForWeChat,
        uploadImageToWeChatCDN
    };
}
