// 移除 CSS 注释与 @media / @keyframes / @font-face 等嵌套规则块，避免破坏普通选择器解析
function stripCssCommentsAndAtRules(cssText) {
    // 1. 先移除 /* ... */ 注释
    const withoutComments = cssText.replace(/\/\*[\s\S]*?\*\//g, '');

    // 2. 用花括号深度状态机过滤所有顶层 @ 规则
    let output = '';
    let i = 0;
    const len = withoutComments.length;

    while (i < len) {
        const ch = withoutComments[i];

        if (ch === '@') {
            // 扫描到分号或左花括号
            let j = i + 1;
            while (j < len && withoutComments[j] !== ';' && withoutComments[j] !== '{') {
                j++;
            }
            if (j >= len) break;

            if (withoutComments[j] === ';') {
                // 单行规则如 @charset / @import
                i = j + 1;
                continue;
            }

            // 块级规则如 @media / @keyframes / @supports，跳过整段匹配花括号
            let depth = 1;
            j++;
            while (j < len && depth > 0) {
                if (withoutComments[j] === '{') depth++;
                else if (withoutComments[j] === '}') depth--;
                j++;
            }
            i = j;
            continue;
        }

        output += ch;
        i++;
    }

    return output;
}

// 拆分顶层逗号选择器，跳过引号或方括号内部逗号
function splitSelectors(selectorText) {
    const selectors = [];
    let current = '';
    let bracketDepth = 0;
    let quote = null;

    for (let i = 0; i < selectorText.length; i++) {
        const ch = selectorText[i];
        if (quote) {
            current += ch;
            if (ch === quote && selectorText[i - 1] !== '\\') quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            current += ch;
            continue;
        }
        if (ch === '[') bracketDepth++;
        else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);

        if (ch === ',' && bracketDepth === 0) {
            const trimmed = current.trim();
            if (trimmed) selectors.push(trimmed);
            current = '';
        } else {
            current += ch;
        }
    }

    const tail = current.trim();
    if (tail) selectors.push(tail);
    return selectors;
}

// 按块提取普通 CSS 规则，跳过嵌套异常块与伪类/伪元素
function parseCssRules(cssText) {
    const cleaned = stripCssCommentsAndAtRules(cssText);
    const rules = [];
    let i = 0;
    const len = cleaned.length;

    while (i < len) {
        const openIdx = cleaned.indexOf('{', i);
        if (openIdx === -1) break;

        const selectorRaw = cleaned.slice(i, openIdx).trim();
        let depth = 1;
        let j = openIdx + 1;
        while (j < len && depth > 0) {
            if (cleaned[j] === '{') depth++;
            else if (cleaned[j] === '}') depth--;
            j++;
        }

        const declarationsRaw = cleaned.slice(openIdx + 1, Math.max(openIdx + 1, j - 1)).trim();
        i = j;

        if (!selectorRaw || !declarationsRaw) continue;
        // 避免把未闭合或嵌套块误当声明
        if (declarationsRaw.includes('{')) continue;

        rules.push({ selectorRaw, declarationsRaw });
    }

    return rules;
}

// 解析行内声明字符串，保持属性值为原始大小写
function parseDeclarations(str) {
    const result = {};
    const parts = [];
    let current = '';
    let parenDepth = 0;
    let quote = null;

    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (quote) {
            current += ch;
            if (ch === quote && str[i - 1] !== '\\') quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            current += ch;
            continue;
        }
        if (ch === '(') parenDepth++;
        else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);

        if (ch === ';' && parenDepth === 0) {
            if (current.trim()) parts.push(current);
            current = '';
        } else {
            current += ch;
        }
    }
    if (current.trim()) parts.push(current);

    for (const part of parts) {
        const colonIndex = part.indexOf(':');
        if (colonIndex === -1) continue;
        const prop = part.substring(0, colonIndex).trim().toLowerCase();
        const val = part.substring(colonIndex + 1).trim();
        if (prop && val) result[prop] = val;
    }
    return result;
}

function serializeStyles(obj) {
    return Object.entries(obj).map(([k, v]) => `${k}: ${v}`).join('; ');
}

// 将文档级 <style> 规则转为行内样式，同时清洗整页脏标签并完整保护内联 <svg> 及其内部 <style> 与动画标签
function convertStylesToInline(html) {
    if (typeof html !== 'string' || !html.trim()) return '';

    const hasDocumentWrapper = /<\s*(?:!doctype|html|head|body)\b/i.test(html);
    const hasDirtyTags = /<\s*(?:script|noscript|meta|link|title)\b/i.test(html);

    const doc = new DOMParser().parseFromString(html, 'text/html');

    // 仅提取位于 <svg> 外部的文档级 <style> 标签，绝不触碰 SVG 内部样式或动画
    const allStyles = Array.from(doc.querySelectorAll('style'));
    const docStyles = allStyles.filter(el => !el.closest('svg'));
    const cssTexts = [];
    docStyles.forEach(el => {
        cssTexts.push(el.textContent || '');
        el.remove();
    });

    // 清除 body 内的脚本与元数据脏标签，不触碰 <svg> 内部标签
    const dirtyElements = Array.from(doc.body.querySelectorAll('script, noscript, meta, link, title'));
    let removedDirty = false;
    dirtyElements.forEach(el => {
        if (!el.closest('svg')) {
            el.remove();
            removedDirty = true;
        }
    });

    // 纯片段且无需内联或清洗时，原样返回避免无谓改动内联 SVG 属性序列
    if (cssTexts.length === 0 && !hasDocumentWrapper && !hasDirtyTags && !removedDirty) {
        return html;
    }

    // 收集并应用样式规则
    for (const cssText of cssTexts) {
        const rules = parseCssRules(cssText);
        for (const { selectorRaw, declarationsRaw } of rules) {
            const newStyles = parseDeclarations(declarationsRaw);
            if (Object.keys(newStyles).length === 0) continue;

            const subSelectors = splitSelectors(selectorRaw);
            for (const subSelector of subSelectors) {
                // 跳过 @ 规则及伪类/伪元素选择器，以及纯 html/body 全局重置选择器
                if (
                    !subSelector ||
                    subSelector.includes('@') ||
                    subSelector.includes(':') ||
                    /^(html|body)$/i.test(subSelector)
                ) {
                    continue;
                }

                let matched;
                try {
                    matched = doc.body.querySelectorAll(subSelector);
                } catch {
                    continue;
                }

                const skipInlineStyleTags = new Set([
                    'animate',
                    'animatetransform',
                    'animatemotion',
                    'set',
                    'mpath',
                    'defs',
                    'title',
                    'desc',
                    'style'
                ]);

                matched.forEach(el => {
                    // 保留文档级 <style> 对 <svg> 及其图形元素的样式内联，仅跳过 SMIL 动画与元数据标签
                    if (skipInlineStyleTags.has(el.tagName.toLowerCase())) return;
                    const existing = parseDeclarations(el.getAttribute('style') || '');
                    // 原有行内 style 优先级高于样式表规则
                    const merged = { ...newStyles, ...existing };
                    el.setAttribute('style', serializeStyles(merged));
                });
            }
        }
    }

    return doc.body.innerHTML;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        convertStylesToInline,
        stripCssCommentsAndAtRules,
        parseCssRules,
        parseDeclarations,
        serializeStyles
    };
}
